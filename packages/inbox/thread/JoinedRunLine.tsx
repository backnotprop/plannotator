/**
 * The line under a reply whose "Start a new one" started one more session into the thread (`launch.joins`): that
 * session's own run line (Starting…, a failure with Try again, Stop), the thread read's `joined_runs` for the reply.
 * The thread's own line, header and row stay the thread's launch's: a joined session never takes them over.
 */
import { inboxLaunchInRex, type InboxMessageWire, type InboxThread } from '@plannotator/core/inbox-types';
import { RunLine } from '../components/RunLine';

// Thread.tsx (at its size ceiling) takes the thread's own line from here too, and the reply's tags without a session
// "Start a new one" has not started yet (joinedStart.ts).
export { RunLine };
export { startedTags } from './joinedStart';

/** The reply's article, then its session's line, when it has one. */
export function withJoinedRun(nodes: React.ReactNode[], message: InboxMessageWire, thread: InboxThread, at: { local: boolean; machine: { id: string; name: string } | null; onChanged?: () => void }): React.ReactNode[] {
  const launch = message.launch;
  const run = launch?.joins ? thread.joined_runs?.[message.id] : undefined;
  if (!launch || !run) return nodes;
  // Open in Terminal: this computer's own window, as the thread's line has it.
  const canOpen = at.local && !inboxLaunchInRex(launch) && (!!launch.session_ref || !!run.untrusted);
  return [
    ...nodes,
    <div className="ib-msg" key={`${message.id}-joined-run`} data-joined-run={message.id}>
      <RunLine run={run} canOpen={canOpen} machine={at.machine?.id ?? null} machineName={at.machine?.name ?? null} onChanged={() => at.onChanged?.()} />
    </div>,
  ];
}
