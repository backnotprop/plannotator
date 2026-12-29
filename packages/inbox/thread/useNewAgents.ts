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

/** An agent the draft tagged under another label ("Claude Code (another session)") keeps it while the draft stands, so its words still tag it. */
export const asDraftSays = (agents: TagOption[], said: ReadonlyMap<string, string>): TagOption[] =>
  agents.some((one) => said.has(one.id) && said.get(one.id) !== one.label)
    ? agents.map((one) => (said.has(one.id) && said.get(one.id) !== one.label ? { ...one, label: said.get(one.id)!, name: one.name ?? one.label } : one))
    : agents;

/** The box's `@` list: the agents, then what the thread's computer can start. */
export function useAgentsAndStarts(
  listed: TagOption[],
  { block, on, asleep }: { block: InboxComposeLaunch | undefined; on: boolean; asleep: boolean },
  project: InboxThread['project'],
  typed: readonly string[],
  draft: readonly string[] | undefined,
  had: ReadonlySet<string>,
  /** The draft's tags as its words say them. */
  said?: readonly { session: string; label: string }[],
): TagOption[] {
  const saidKey = JSON.stringify(said?.map(({ session, label }) => [session, label]) ?? []);
  const agents = useMemo(() => asDraftSays(listed, new Map(JSON.parse(saidKey) as [string, string][])), [listed, saidKey]);
  const host = agents.find((o) => o.owner)?.host ?? null;
  return useMemo(() => {
    const starts = on ? newAgents(block, project, host, [...typed, ...(draft ?? [])], asleep, had) : [];
    return starts.length > 0 ? [...agents, ...starts] : agents;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, on, block, project.id, host, typed, draft, asleep, had]);
}
