import { useMemo, useRef, useState, type ReactNode } from 'react';
import { RunStopSlot } from '../components/RunStop';
import type { InboxMessageWire, InboxRun } from '@plannotator/core/inbox-types';
import { useSubagentsSwitch, useThreadSubagents } from '../data/subagents';
import { useCoordinatorRexWait } from '../coordinator/rexWait';
import { useOutsideRun } from './outsideRun';
import { handoffs, Subagents } from './Subagents';
import { isWorking } from './sharedActivity';
import { WorkLine, type WorkLineProps } from './WorkLine';
import { SubagentWords, subagentsAlso } from './SubagentWords';
import { StepsButton, type StepsButtonProps } from '../steps/StepsButton';
import { stepsBeforeTurn } from '../steps/model';

interface ThreadWork {
  threadId: string;
  machine: string | null;
  feed: readonly InboxMessageWire[];
  hidden: boolean;
  inFoot: boolean;
  /** The Inbox started its agent, and that run's own line speaks. */
  launched: boolean;
  /** A coordinator's chat: its Rex pane's wait shows in the foot ("Waiting in Rex"). */
  coordinator?: boolean;
  onJump: (messageId: string) => void;
  onPanel?: () => void;
}

/** The conversation follows membership and state. WorkLine follows the actions
 * separately so that the next action never redraws the whole conversation. */
export function useThreadWork({ threadId, machine, feed, hidden, inFoot, launched, coordinator = false, onJump, onPanel }: ThreadWork) {
  // An agent the Inbox did not start (opened by hand in a terminal, in T3 Code): the same line, with no Stop.
  const outside = useOutsideRun(inFoot && !hidden && !launched, threadId, machine, feed);
  // An ordinary thread's for everyone; a coordinator's, and their actions in a run's line, only with the switch `subagents`.
  const switchOn = useSubagentsSwitch();
  const all = useThreadSubagents(hidden ? null : threadId, machine, { rows: false, open: null, every: true, ordinary: !coordinator })?.subagents;
  // Only a coordinator's chat marks where they started; an ordinary thread's conversation says nothing of them (the
  // person, 2026-12-17: "I'm not certain we need to pollute the thread"): they are in the checklist's panel.
  const gaps = useMemo(() => coordinator && all?.length ? handoffs(feed, all) : null, [coordinator, feed, all]);
  const workers = inFoot && all?.length ? all : null;
  const running = workers?.filter(isWorking);
  const live = running?.length ? { thread: threadId, since: Math.min(...running.map(one => one.started_at)) } : undefined;
  // Its subagents at work here speak in the checklist beside Reply, or in its place (SubagentWords.tsx), never in a line of their own.
  const subs = !!live && !coordinator;
  // A coordinator's panel the person opened outlasts the turn: its line stays, as the finished summary, until they close it.
  const [panelIn, setPanelIn] = useState<string | null>(null);
  const lastRun = useRef<{ thread: string; run: InboxRun } | null>(null);
  const onPanelOpen = (open: boolean) => setPanelIn(open ? threadId : null);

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

  /** The run the foot's line draws. While its subagents work here, the agent's own line speaks only for a run the Inbox
   * started (it carries their actions too). A `quiet` run works in other threads as well: no line, so no Stop beside it. */
  const lineRun = (launch: InboxRun | null) => (launch?.quiet && !coordinator ? null : launch ?? (subs ? null : outside));
  /** The lists that head the work, the turn's own first; none when every one was over before the turn began. */
  function heading(lists: StepsButtonProps['lists'], run: InboxRun) {
    if (coordinator) return lists;
    const old = lists.filter(list => stepsBeforeTurn(list, run.since));
    return old.length === lists.length ? [] : [...lists.filter(list => !old.includes(list)), ...old];
  }

  function drawn({ stop, waiting = null, empty = null, ...line }: StripProps) {
    const now = lineRun(line.run);
    if (now) lastRun.current = { thread: threadId, run: now };
    const run = now ?? (coordinator && panelIn === threadId && lastRun.current?.thread === threadId ? lastRun.current.run : null);
    if (!run && !line.pending && !(coordinator && workers) && !waiting) return empty;
    return (
      <div className="ib-work-strip" data-work-strip="" data-work-sending={line.pending ? '' : undefined}>
        {stop && run && line.run && <RunStopSlot slot={stop} />}
        {waiting && !line.pending ? (
          <span className="ib-work-line" data-work-waiting="" role="status">
            <span className="ib-work-pair"><span className="ib-work-activity"><span className="ib-work-dot" />{waiting}</span></span>
          </span>
        ) : (run || line.pending || live) && <WorkLine {...line} lists={run ? heading(line.lists, run) : line.lists} run={run} workers={switchOn ? live : undefined} machine={machine} onPanelOpen={coordinator ? onPanelOpen : undefined} />}
        {workers && coordinator && <Subagents threadId={threadId} machine={machine} onJump={onJump} all={workers} onPanel={onPanel} />}
      </div>
    );
  }

  /** The checklist beside Reply, carrying what its subagents do; with no checklist, those words alone in its place.
   * Not while the line above holds it (`launch`: the Inbox's own run there). */
  function steps(props: StepsButtonProps, launch: InboxRun | null) {
    const run = coordinator ? launch : lineRun(launch);
    if (run && (coordinator || !props.lists.length || heading(props.lists, run).length)) return null;
    const own = !coordinator && workers ? { threadId, machine, all: workers, onJump } : null;
    if (props.lists.length) return <StepsButton {...props} also={own && subagentsAlso(own)} />;
    return own && <SubagentWords {...own} phone={props.phone} />;
  }

  return { markersAt, strip, steps, inFoot: !!workers, active: !!live && !subs };
}

/** `empty`: what stands in the foot while nothing shows (a coordinator's chat keeps the line's room, so nothing moves). */
type StripProps = Omit<WorkLineProps, 'machine' | 'workers'> & { stop?: (el: HTMLElement | null) => void; waiting?: string | null; empty?: ReactNode };

function RexWaitStrip({ chat, draw }: { chat: string; draw: (waiting: string | null) => ReactNode }) {
  return draw(useCoordinatorRexWait(chat, true));
}
