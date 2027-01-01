import { useMemo } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import type { MachinesModel } from '../machines';
import { agentOwnName, listedAgent, threadSessions, type ThreadSession } from '../agents/model';
import { useInboxAgentsWho } from '../agentsList';
import type { useSessionLabels } from '../sessionLabels';
import type { useAgentNames } from '../agents/agentNames';
import { givenName } from '../agents/agentNames';
import type { TagOption } from '../tags';

const NO_MACHINES: MachinesModel = { self: null, all: [], linked: [], names: new Map(), away: new Set() };
const NO_ROWS: readonly InboxListRow[] = [];
const NO_SESSIONS: readonly ThreadSession[] = [];

/** The thread's agents by session: the name it shows for each, and the one it holds (threadNames.ts), absent when its computer keeps none. */
export type ThreadNames = ReadonlyMap<string, { name: string; label?: string }>;
const NO_NAMES: ThreadNames = new Map();

export function useThreadSessions(
  participants: Parameters<typeof threadSessions>[0],
  agentContext: { rows: readonly InboxListRow[]; machines: MachinesModel } | null,
  machine: MachineView | null,
  sessionLabels: ReturnType<typeof useSessionLabels>,
) {
  const several = participants.length > 1;
  const agentsWho = useInboxAgentsWho(several);
  const sessions = useMemo(
    () => (several ? threadSessions(participants, agentsWho, agentContext?.machines ?? NO_MACHINES, agentContext?.rows ?? NO_ROWS, machine?.id ?? null, sessionLabels) : NO_SESSIONS),
    [several, participants, agentsWho, agentContext, machine, sessionLabels],
  );
  const sessionNames = useMemo(() => new Map(sessions.length > 1 ? sessions.flatMap((s) => s.sessions.map((id) => [id, s.name] as const)) : []), [sessions]);
  return { sessions, sessionNames };
}

/**
 * The tag options with the names the person gave: a picker row leads with that name, its token's label after it in
 * the detail, so the person sees what the `@` token will say. The token itself keeps `label` (an agent never sees an
 * Inbox name). An agent with no name of its own reads as the sidebar's Agents name it (`agents`): its host's title for
 * it, else the first thread it got. One of the thread's own agents (`inThread`) reads as its messages do.
 */
export function namedTagOptions(options: readonly TagOption[], agentNames: ReturnType<typeof useAgentNames>, agents: ReturnType<typeof useInboxAgentsWho> = null, inThread: ThreadNames = NO_NAMES): TagOption[] {
  return options.map((found) => {
    // With a title of its own the row has it already, cut to fit.
    const here = found.full ? undefined : inThread.get(found.id);
    const { name: _, ...plain } = found;
    const option = here ? { ...plain, label: here.label ?? found.label, ...(here.name !== (here.label ?? found.label) ? { name: here.name } : {}) } : found;
    const given = givenName(agentNames, option.id);
    if (!given) {
      if (here) return option;
      const listed = option.wakes && !option.full && !option.here ? listedAgent(agents, option.id)?.agent : undefined;
      const name = listed && (agentOwnName(listed) || listed.first_thread?.name.trim());
      return name ? { ...option, name } : option;
    }
    const detail = given === option.label ? option.detail : option.detail ? `${option.label} · ${option.detail}` : option.label;
    return { ...option, name: given, detail };
  });
}

/** `namedTagOptions` for the reply box: the agents' own names are read while it is `open`; `seam`: a coordinator's own list. */
export function useNamedTagOptions(options: readonly TagOption[], agentNames: ReturnType<typeof useAgentNames>, open: boolean, seam: ((options: TagOption[]) => TagOption[]) | null | undefined, inThread: ThreadNames): TagOption[] {
  const agents = useInboxAgentsWho(open);
  return useMemo(() => {
    const named = namedTagOptions(options, agentNames, agents, inThread);
    return seam ? seam(named) : named;
  }, [options, agentNames, agents, seam, inThread]);
}
