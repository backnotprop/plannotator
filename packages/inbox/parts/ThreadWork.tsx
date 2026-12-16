import { useMemo, type ReactNode } from 'react';
import { RunStopSlot } from '../components/RunStop';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { useThreadSubagents } from '../data/subagents';
import { OutsideStop } from './OutsideStop';
import { useOutsideRun, useStoppable } from './outsideRun';
import { handoffs, Subagents } from './Subagents';
import { isWorking } from './sharedActivity';
import { WorkLine, type WorkLineProps } from './WorkLine';

interface ThreadWork {
  threadId: string;
  machine: string | null;
  feed: readonly InboxMessageWire[];
  hidden: boolean;
  inFoot: boolean;
  /** The Inbox started its agent, and that run's own line speaks. */
  launched: boolean;
  onJump: (messageId: string) => void;
  onPanel?: () => void;
  /** Why a Stop did not work. */
  onError: (words: string | null) => void;
}

/** The conversation follows membership and state. WorkLine follows the actions
 * separately so that the next action never redraws the whole conversation. */
export function useThreadWork({ threadId, machine, feed, hidden, inFoot, launched, onJump, onPanel, onError }: ThreadWork) {
  // An agent the Inbox did not start (opened by hand in a terminal, in T3 Code): the same line, with no Stop.
  const outside = useOutsideRun(inFoot && !hidden && !launched, threadId, machine, feed);
  const stoppable = useStoppable(outside, threadId, machine);
  const stop: ReactNode = stoppable && <OutsideStop key={threadId} threadId={threadId} machine={machine} onError={onError} />;
  const all = useThreadSubagents(hidden ? null : threadId, machine, { rows: false, open: null, every: true })?.subagents;
  const gaps = useMemo(() => all?.length ? handoffs(feed, all) : null, [feed, all]);
  const workers = inFoot && all?.length ? all : null;
  const running = workers?.filter(isWorking);
  const live = running?.length ? { thread: threadId, since: Math.min(...running.map(one => one.started_at)) } : undefined;

  function markersAt(index: number) {
    const gap = gaps?.get(index);
    if (!gap) return null;
    return Array.from(gap, ([session, batch]) =>
      <div className="ib-sub-marker" key={`sub-${session}-${Math.min(...batch.map(one => one.started_at))}`}>
        <Subagents threadId={threadId} machine={machine} onJump={onJump} all={batch} marker />
      </div>);
  }

  function strip({ stop: slot, ...line }: Omit<WorkLineProps, 'machine' | 'workers'> & { stop?: (el: HTMLElement | null) => void }) {
    const run = line.run ?? outside;
    if (!run && !line.pending && !workers) return null;
    return (
      <div className="ib-work-strip" data-work-strip="" data-work-sending={line.pending ? '' : undefined}>
        {(run || line.pending || live) && <WorkLine {...line} run={run} workers={live} machine={machine} />}
        {workers && <Subagents threadId={threadId} machine={machine} onJump={onJump} all={workers} onPanel={onPanel} />}
        {slot && (line.run || stoppable) && <RunStopSlot slot={slot} />}
      </div>
    );
  }

  return { markersAt, strip, inFoot: !!workers, active: !!live, stop };
}
