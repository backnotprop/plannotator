import { useMemo, type ReactNode } from 'react';
import { RunStopSlot } from '../components/RunStop';
import { useThreadSubagents } from '../data/subagents';
import { useCoordinatorRexWait } from '../coordinator/rexWait';
import { handoffs, Subagents } from './Subagents';
import { isWorking } from './sharedActivity';
import { WorkLine, type WorkLineProps } from './WorkLine';

interface ThreadWork {
  threadId: string;
  machine: string | null;
  feed: readonly { created_at: string }[];
  hidden: boolean;
  inFoot: boolean;
  /** A coordinator's chat: its Rex pane's wait shows in the foot ("Waiting in Rex"). */
  coordinator?: boolean;
  onJump: (messageId: string) => void;
  onPanel?: () => void;
}

/** The conversation follows membership and state. WorkLine follows the actions
 * separately so that the next action never redraws the whole conversation. */
export function useThreadWork({ threadId, machine, feed, hidden, inFoot, coordinator = false, onJump, onPanel }: ThreadWork) {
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

  // `waiting`: its agent waits on the person in its terminal ("Waiting in Rex"): said in place of the working line. A
  // coordinator's chat reads it in its own small part (RexWaitStrip), so no other thread follows the agents for it.
  function strip(props: StripProps) {
    if (coordinator && inFoot && props.waiting === undefined) return <RexWaitStrip chat={threadId} draw={(waiting) => drawn({ ...props, waiting })} />;
    return drawn(props);
  }

  function drawn({ stop, waiting = null, empty = null, ...line }: StripProps) {
    if (!line.run && !line.pending && !workers && !waiting) return empty;
    return (
      <div className="ib-work-strip" data-work-strip="" data-work-sending={line.pending ? '' : undefined}>
        {waiting && !line.pending ? (
          <span className="ib-work-line" data-work-waiting="" role="status">
            <span className="ib-work-pair"><span className="ib-work-activity"><span className="ib-work-dot" />{waiting}</span></span>
          </span>
        ) : (line.run || line.pending || live) && <WorkLine {...line} workers={live} machine={machine} />}
        {workers && <Subagents threadId={threadId} machine={machine} onJump={onJump} all={workers} onPanel={onPanel} />}
        {stop && line.run && <RunStopSlot slot={stop} />}
      </div>
    );
  }

  return { markersAt, strip, inFoot: !!workers, active: !!live };
}

/** `empty`: what stands in the foot while nothing shows (a coordinator's chat keeps the line's room, so nothing moves). */
type StripProps = Omit<WorkLineProps, 'machine' | 'workers'> & { stop?: (el: HTMLElement | null) => void; waiting?: string | null; empty?: ReactNode };

function RexWaitStrip({ chat, draw }: { chat: string; draw: (waiting: string | null) => ReactNode }) {
  return draw(useCoordinatorRexWait(chat, true));
}
