import { useMemo } from 'react';
import type { InboxComposeLaunch, InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import { useReplyLaunchBlock } from '../data/replyLaunch';
import type { TagOption } from '../tags';
import { newAgents } from './newAgents';
import { isStartRow } from './replyStart';

/**
 * The thread's computer's launch block, read while its reply box can start agents or the asked session ended. `on`: the
 * box offers new agents, which an older Inbox there and a coordinator's chat do not take.
 */
export function useThreadLaunches(thread: InboxThread, machine: MachineView | null, at: { resolved: boolean; ended: boolean; open: boolean; off: boolean; draft: readonly { session: string }[] | undefined }) {
  const on = !at.resolved && !at.off && (!machine || (machine.marks ?? []).includes(thread.swarm ? 'swarm-starts' : 'reply-starts'));
  const block = useReplyLaunchBlock(!at.resolved && (at.ended || (on && (at.open || !!at.draft?.some((tag) => isStartRow(tag.session))))), machine);
  return { block, on, asleep: !!machine && machine.state !== 'online' };
}

/** The box's `@` list: the agents, then what the thread's computer can start. */
export function useAgentsAndStarts(
  agents: TagOption[],
  { block, on, asleep }: { block: InboxComposeLaunch | undefined; on: boolean; asleep: boolean },
  project: InboxThread['project'],
  typed: readonly string[],
  draft: readonly string[] | undefined,
): TagOption[] {
  const host = agents.find((o) => o.owner)?.host ?? null;
  return useMemo(() => {
    const starts = on ? newAgents(block, project, host, [...typed, ...(draft ?? [])], asleep) : [];
    return starts.length > 0 ? [...agents, ...starts] : agents;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, on, block, project.id, host, typed, draft, asleep]);
}
