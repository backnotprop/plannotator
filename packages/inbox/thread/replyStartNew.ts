/**
 * "Start a new one" in the reply's "to" list (the last row of "Add an agent", the owner's pick from the multi-agent
 * thread pictures, 2026-12-09): one more session, started into this live thread beside the reply's recipient.
 * Offered only when the thread's machine can start an agent in the thread's project (New message's own read,
 * `data/replyLaunch.ts`: none, no row). With one agent there it is that agent's row; with several, a press shows one
 * row per agent, as New message's "Start new" does. The pick ticks "New <agent> session" (New message's name for a
 * session not started yet) beside the others, and starts nothing: the Send carries it as `add_launch` (the server's
 * inbox-reply-add-launch.ts), with that machine's last model and effort, as the reply's start row does.
 */
import { useCallback, useMemo, useState } from 'react';
import type { InboxComposeLaunch, InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import { useReplyLaunchBlock } from '../data/replyLaunch';
import type { RecipientRow } from '../replyRecipients';
import { REPLY_BOX_WORDS } from '@plannotator/ui/components/inbox-thread/reply';

/** Its rows' ids (a draft keeps them with its `recipients`): never a session's. `add-new:` alone: the row that shows the agents. */
const PREFIX = 'add-new:';

export const isStartNewRow = (id: string | null | undefined): boolean => !!id && id.startsWith(PREFIX);

type Agent = InboxComposeLaunch['agents'][number];

/** The agents that can start in the thread's project on its machine, and that project's name; null: no row. */
export function startNewPlace(block: InboxComposeLaunch | null | undefined, thread: Pick<InboxThread, 'project'>): { agents: Agent[]; project: string } | null {
  if (!block || block.agents.length === 0) return null;
  const project = block.projects.find((p) => p.exists && (p.id === thread.project.id || p.root === thread.project.root));
  return project ? { agents: block.agents, project: project.name } : null;
}

/** The rows: the agent picked ("New <agent> session"), else the agents (shown), else "Start a new one". */
export function startNewRows(place: ReturnType<typeof startNewPlace>, state: { picked: string | null; shown: boolean }, words: { startNew: string }, asleep = false): RecipientRow[] {
  if (!place) return [];
  const row = (id: string, host: string, label: string, choose = false): RecipientRow => ({ session: id, host, label, short: label, state: 'live', alone: false, adds: true, start: { project: place.project, asleep, ...(choose ? { choose: true } : {}) } });
  const picked = place.agents.find((a) => a.agent === state.picked);
  if (picked) return [row(`${PREFIX}${picked.agent}`, picked.agent, `New ${picked.name} session`)];
  if (place.agents.length === 1) return [row(`${PREFIX}${place.agents[0]!.agent}`, place.agents[0]!.agent, words.startNew)];
  if (state.shown) return place.agents.map((a) => row(`${PREFIX}${a.agent}`, a.agent, a.name));
  return [row(PREFIX, place.agents[0]!.agent, words.startNew, true)];
}

/** The Send's `add_launch` for the ids the reply goes to, or null. */
export function startNewSend(place: ReturnType<typeof startNewPlace>, ids: readonly string[] | null | undefined): { agent: string; label: string; model?: string; effort?: string; primary_agent?: string } | null {
  const id = ids?.find((one) => isStartNewRow(one) && one !== PREFIX);
  const agent = id ? place?.agents.find((a) => a.agent === id.slice(PREFIX.length)) : undefined;
  if (!agent) return null;
  const last = agent.choices?.last;
  return { agent: agent.agent, label: agent.name, ...(last?.model ? { model: last.model } : {}), ...(last?.effort ? { effort: last.effort } : {}), ...(last?.primary_agent ? { primary_agent: last.primary_agent } : {}) };
}

/**
 * The thread's "Start a new one": its rows, `pick` (a press or a tick on one of them; true when it only showed the
 * agents, so nothing is ticked), `send` (the Send's `add_launch`, `{}` without one) and `without` (the ids a Send's
 * tags take: never these rows).
 */
export function useReplyStartNew(input: { active: boolean; machine: MachineView | null; thread: InboxThread }) {
  const block = useReplyLaunchBlock(input.active, input.machine);
  const place = input.active ? startNewPlace(block, input.thread) : null;
  const [state, setState] = useState<{ thread: string; picked: string | null; shown: boolean }>({ thread: '', picked: null, shown: false });
  const own = state.thread === input.thread.thread_id ? state : { picked: null, shown: false };
  const asleep = !!input.machine && input.machine.state !== 'online';
  const placeKey = place ? `${place.project}\n${place.agents.map((a) => `${a.agent}:${a.name}`).join('\n')}` : '';
  // One array while nothing it shows changed: the list's rows are memoized on it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => startNewRows(place, own, { startNew: REPLY_BOX_WORDS.recipientStartNew }, asleep), [placeKey, own.picked, own.shown, asleep]);
  const threadId = input.thread.thread_id;
  const pick = useCallback(
    (row: RecipientRow): boolean => {
      if (!isStartNewRow(row.session)) return false;
      if (row.session === PREFIX) {
        setState({ thread: threadId, picked: null, shown: true });
        return true;
      }
      const agent = row.session.slice(PREFIX.length);
      setState((was) => ({ thread: threadId, picked: was.thread === threadId && was.picked === agent ? null : agent, shown: false }));
      return false;
    },
    [threadId],
  );
  return {
    rows,
    pick,
    send: (ids: readonly string[] | null | undefined) => {
      const add = startNewSend(place, ids);
      return add ? { add_launch: add } : {};
    },
    without: (ids: readonly string[]) => ids.filter((id) => !isStartNewRow(id)),
  };
}
