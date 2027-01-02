import type { InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import type { AskingSession } from '../components/ReplyRoute';
import { wordsMessage } from '../sendTargets';
import { replyStartsOf } from './replyStart';
import { useThreadLaunches } from './useNewAgents';

/**
 * What the thread's computer can start for this reply: its launch block (`launches`), the reply list's start row and
 * whether the saved line offers Resume. `toEvent`: the super thread's event the words answer; no agent gets them
 * unless the person starts one (the start row).
 */
export function useReplyStarts(thread: InboxThread, machine: MachineView | null, asking: AskingSession | null, at: Parameters<typeof useThreadLaunches>[2]) {
  const toEvent = at.resolved || asking ? undefined : wordsMessage(thread).super_event;
  const launches = useThreadLaunches(thread, machine, { ...at, ended: at.ended || !!toEvent });
  return { launches, toEvent, ...replyStartsOf(launches.block, thread, asking, launches.asleep, toEvent) };
}
