/**
 * "Start a new one" in the reply's "to" list (the last row of "Add an agent", the owner's pick from the multi-agent
 * thread pictures, 2026-12-09): one more session, started into this live thread beside the reply's recipient.
 * Offered only when the thread's machine can start an agent in the thread's project (New message's own read,
 * `data/replyLaunch.ts`: none, no row). With one agent there it is that agent's row; with several, a press shows one
 * row per agent, as New message's "Start new" does. The pick ticks "New <agent> session" (New message's name for a
 * session not started yet) beside the others, and starts nothing. Ticked, the row carries New message's own value
 * buttons for a new session (StartNewValues.tsx: the agent where several can start, "Starts in", model · effort),
 * defaulting as New message does; Send reads "Trust and start" where New message's would. The Send carries it all as
 * `add_launch` (the server's inbox-reply-add-launch.ts) in New message's `to.launch` field names.
 */
import { useMemo, useState } from 'react';
import type { InboxComposeLaunch, InboxThread } from '@plannotator/core/inbox-types';
import { InboxApiError, type MachineView } from '../api';
import { useReplyLaunchRead } from '../data/replyLaunch';
import type { RecipientRow } from '../replyRecipients';
import { REPLY_BOX_WORDS } from '@plannotator/ui/components/inbox-thread/reply';
import type { RecipientStartValues } from '@plannotator/ui/components/inbox-thread/reply/types';
import { useStartNewValues } from './StartNewValues';

/** Its rows' ids (a draft keeps them with its `recipients`): never a session's. `add-new:` alone: the row that shows the agents. */
const PREFIX = 'add-new:';
/** New message's Send for a folder its agent does not trust yet (compose/ComposeDialog.tsx `sendLabel`). */
const TRUST_AND_START = 'Trust and start';

export const isStartNewRow = (id: string | null | undefined): boolean => !!id && id.startsWith(PREFIX);

type Agent = InboxComposeLaunch['agents'][number];

/** The agents that can start in the thread's project on its machine, and that project; null: no row. */
export function startNewPlace(block: InboxComposeLaunch | null | undefined, thread: Pick<InboxThread, 'project'>): { agents: Agent[]; project: string; projectId: string; root: string } | null {
  if (!block || block.agents.length === 0) return null;
  const project = block.projects.find((p) => p.exists && (p.id === thread.project.id || p.root === thread.project.root));
  return project ? { agents: block.agents, project: project.name, projectId: project.id, root: project.root } : null;
}

/** The rows: the agent picked ("New <agent> session"), else the agents (shown), else "Start a new one". */
export function startNewRows(place: ReturnType<typeof startNewPlace>, state: { picked: string | null; shown: boolean }, words: { startNew: string }, asleep = false): RecipientRow[] {
  if (!place) return [];
  const row = (id: string, host: string, label: string, choose = false): RecipientRow => ({ session: id, host, label, short: label, state: 'live', alone: false, adds: true, start: { project: place.project, asleep, ...(choose ? { choose: true } : {}) } });
  const picked = place.agents.find((a) => a.agent === state.picked);
  if (picked && !state.shown) return [row(`${PREFIX}${picked.agent}`, picked.agent, `New ${picked.name} session`)];
  if (place.agents.length === 1) return [row(`${PREFIX}${place.agents[0]!.agent}`, place.agents[0]!.agent, words.startNew)];
  if (state.shown) return place.agents.map((a) => row(`${PREFIX}${a.agent}`, a.agent, a.name));
  return [row(PREFIX, place.agents[0]!.agent, words.startNew, true)];
}

/** What New message's `to.launch` takes besides the agent and folder: model, effort, OpenCode agent, `start_in`, `place`, `trust`. */
export type StartNewChoice = { model?: string; effort?: string; primary_agent?: string; start_in?: string; place?: unknown; trust?: { folder: string; facts: string[] } };

/** The Send's `add_launch` for the ids the reply goes to, or null: the agent picked, with the row's choices. */
export function startNewSend(place: ReturnType<typeof startNewPlace>, ids: readonly string[] | null | undefined, choice: StartNewChoice = {}): ({ agent: string; label: string } & StartNewChoice) | null {
  const id = ids?.find((one) => isStartNewRow(one) && one !== PREFIX);
  const agent = id ? place?.agents.find((a) => a.agent === id.slice(PREFIX.length)) : undefined;
  if (!agent) return null;
  return { agent: agent.agent, label: agent.name, ...choice };
}

/** The agent a kept choice ticked ("Start a new one" in a restored draft's `recipients`), or null. */
export function startNewPicked(ids: readonly string[] | null | undefined): string | null {
  const id = ids?.find((one) => isStartNewRow(one) && one !== PREFIX);
  return id ? id.slice(PREFIX.length) : null;
}

/**
 * The choice with "Start a new one" never first: the first recipient is the session the reply answers, and the new
 * session is no session yet. With only the tick left, `lead` (the box's own aim, else the default) answers; with no
 * lead either, the choice stays as it is and the Send reads its tick wherever it is (`startNewSend`).
 */
export function startNewLast(ids: readonly string[] | null, lead: string | null): readonly string[] | null {
  if (!ids || !isStartNewRow(ids[0])) return ids;
  const others = ids.filter((id) => !isStartNewRow(id));
  const head = others.length > 0 ? others : lead && !isStartNewRow(lead) ? [lead] : [];
  return head.length > 0 ? [...head, ...ids.filter(isStartNewRow)] : ids;
}

/** Trust and start's reading for the agent and project (New message's: the block's `untrusted` entry), or null. */
export function startNewTrust(agent: Agent | null | undefined, projectId: string | null | undefined): { folder: string; facts: string[] } | null {
  const entry = agent && projectId ? agent.untrusted?.[projectId] : undefined;
  return entry ? { folder: entry.folder, facts: entry.facts ?? [] } : null;
}

/**
 * The thread's "Start a new one": its rows, `pick` (a press or a tick on one of them; true when it only showed the
 * agents, so nothing is ticked), `send` (the Send's `add_launch`, `{}` without one), `without` (the ids a Send's tags
 * take: never these rows), `values` (the ticked row's buttons and menus) and `words` (the Send's "Trust and start").
 */
export function useReplyStartNew(input: { active: boolean; machine: MachineView | null; thread: InboxThread; phone?: boolean; saved?: readonly string[] | null }) {
  const [state, setState] = useState<{ thread: string; picked: string | null; shown: boolean }>({ thread: '', picked: null, shown: false });
  // A restored draft's tick ("Start a new one" kept in its `recipients`): that agent is picked, with its values and trust reading.
  const own = state.thread === input.thread.thread_id ? state : { picked: startNewPicked(input.saved), shown: false };
  // Read as New message reads the folder To names once an agent is picked (its trust facts, its default model).
  const first = useReplyLaunchRead(input.active, input.machine);
  const firstPlace = input.active ? startNewPlace(first.block, input.thread) : null;
  const trustPick = own.picked && firstPlace ? { agent: own.picked, project: firstPlace.projectId } : null;
  const read = useReplyLaunchRead(input.active && !!trustPick, input.machine, trustPick);
  const block = trustPick && read.block ? read.block : first.block;
  const place = input.active ? startNewPlace(block, input.thread) : null;
  const asleep = !!input.machine && input.machine.state !== 'online';
  const placeKey = place ? `${place.project}\n${place.agents.map((a) => `${a.agent}:${a.name}`).join('\n')}` : '';
  // One array while nothing it shows changed: the list's rows are memoized on it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => startNewRows(place, own, { startNew: REPLY_BOX_WORDS.recipientStartNew }, asleep), [placeKey, own.picked, own.shown, asleep]);
  const threadId = input.thread.thread_id;
  const agent = place?.agents.find((a) => a.agent === own.picked) ?? null;
  const values = useStartNewValues({
    agent,
    agents: place?.agents.length ?? 0,
    block,
    project: place ? { id: place.projectId, name: place.project, root: place.root } : null,
    home: (trustPick ? read.home : null) ?? first.home,
    machine: input.machine ? { id: input.machine.id, name: input.machine.name } : null,
    phone: input.phone === true,
    onAgents: () => setState({ thread: threadId, picked: own.picked, shown: true }),
  });
  /**
   * A press on one of its rows: the ids the reply goes to after it (`ids` before it), or null for any other row. The
   * row that shows the agents changes nothing; an agent among those shown is ticked (the one picked before goes);
   * the ticked row's own press unticks it. The row's words and its tick always agree.
   */
  const pick = (row: RecipientRow, ids: readonly string[]): string[] | null => {
    if (!isStartNewRow(row.session)) return null;
    if (row.session === PREFIX) {
      setState({ thread: threadId, picked: null, shown: true });
      return [...ids];
    }
    const others = ids.filter((id) => !isStartNewRow(id));
    if (!own.shown && ids.includes(row.session)) {
      setState({ thread: threadId, picked: null, shown: false });
      return others;
    }
    setState({ thread: threadId, picked: row.session.slice(PREFIX.length), shown: false });
    return [...others, row.session];
  };
  const trust = startNewTrust(agent, place?.projectId);
  const startValues: RecipientStartValues = {
    buttons: (row, phone) => (isStartNewRow(row.session) && row.session !== PREFIX ? values.buttons(phone ? 'ib-cp-startlineb' : 'ib-cp-tobtn') : null),
    menu: values.menu,
    open: values.open,
  };
  return {
    rows,
    pick,
    // The press is the consent, to the reading it was made on (New message's `to.launch.trust`): the server refuses a folder that changed since.
    send: (ids: readonly string[] | null | undefined) => {
      const add = startNewSend(place, ids, { ...values.send, ...(trust ? { trust } : {}) });
      return add ? { add_launch: add } : {};
    },
    without: (ids: readonly string[]) => ids.filter((id) => !isStartNewRow(id)),
    /** The choice with its tick never first (`startNewLast`): the reply answers `lead`, the new session rides beside it. */
    last: (ids: readonly string[] | null, lead: string | null) => startNewLast(ids, lead),
    /** A refused Send: a "Starts in" place that runtime no longer has goes back to its default (New message's rule). */
    refused: (cause: unknown) => values.refused(cause instanceof InboxApiError ? cause.code : undefined),
    /** After a Send: nothing picked, the row reads "Start a new one" again. */
    forget: () => setState({ thread: threadId, picked: null, shown: false }),
    values: place ? startValues : undefined,
    /** Trust and start's reading for the agent picked (`startNewTrust`), or null. */
    trust,
    /** The reply box's words while the agent picked waits for Trust and start: Send reads it, as New message's does. */
    words: (ids: readonly string[] | null | undefined) => (trust && startNewSend(place, ids) ? { send: TRUST_AND_START } : undefined),
  };
}
