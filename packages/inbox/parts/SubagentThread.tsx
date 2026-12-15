import { useCallback, useEffect, type ComponentType, useMemo, useRef, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { inboxSubagentUnfinished, type InboxSubagentView } from '@plannotator/core/inbox-subagents';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { ThreadPaneProps } from '../thread/paneProps';
import { OpenSubagent } from './SubagentRow';
import { useThreadSubagents, stopSubagent, subagentsMoved, type ThreadSubagents } from '../data/subagents';
import { HostMark, Icon } from '../icons';
import { StepsList } from '../steps/StepsList';
import { StepList, stepTime, useSecondClock, StepsPopover } from './RunSteps';
import { RollingAction, useRunVisible } from './WorkLine';
import { runAction } from './runAction';
import { isWorking } from './sharedActivity';
import { workerConversation, workerDescendants } from './workerConversation';
import './subagentThread.css';

export interface WorkerView {
  key: string;
  draftId: string;
  thread: InboxThread;
  anchor?: string;
  header: ReactNode;
  body: ReactNode;
  strip: ReactNode;
  writable: boolean;
}

const states = { working: 'Working', waiting: 'Waiting', paused: 'Paused', done: 'Finished', failed: 'Failed', stopped: 'Stopped' };

function WorkerStrip({ one, held, branch, thread, machine, visible, writable }: {
  one: InboxSubagentView; held: ThreadSubagents | null; branch: InboxSubagentView[]; thread: string;
  machine: string | null; visible: boolean; writable: boolean;
}) {
  const [stopping, setStopping] = useState<Set<string> | null>(null);
  const [stopped, setStopped] = useState(0);
  const [error, setError] = useState('');
  const running = isWorking(one);
  const pending = inboxSubagentUnfinished(one.state);
  const unfinished = branch.filter(s => inboxSubagentUnfinished(s.state));
  const count = 1 + unfinished.length;
  const settling = !!stopping && (pending || unfinished.some(s => stopping.has(s.key)));
  const confirmed = stopping && one.state === 'stopped'
    ? 1 + branch.filter(s => stopping.has(s.key) && s.state === 'stopped').length : 0;
  const { ref, visible: inView } = useRunVisible(true);
  const awake = visible && inView;
  useSecondClock(running && awake);
  const shown = useRef(new Map<string, number>());
  const now = Date.now() - (held?.ahead ?? 0);
  const time = one.ended_at ?? (running ? now : null);
  const duration = time !== null ? stepTime(time - one.started_at) : null;
  const action = one.asked ? 'Waiting for your answer' : one.state === 'working' && one.doing ? runAction(one.doing) : states[one.state];
  const goal = one.checklist?.doing;
  const list = held?.work?.checklist;
  const steps = held?.open;
  const stop = async () => {
    setStopping(new Set([one.key, ...unfinished.map(s => s.key)]));
    setError('');
    try {
      await stopSubagent(thread, machine, one.key);
    } catch (e) {
      setStopping(null);
      setError(e instanceof Error ? e.message : 'Couldn’t stop this worker. Try again.');
    }
  };
  useEffect(() => {
    if (!stopping) return;
    if (!settling) {
      if (confirmed) setStopped(confirmed);
      setStopping(null);
      return;
    }
    const timer = setTimeout(() => {
      setStopping(null);
      setError('Stop hasn’t been confirmed. Try again.');
      subagentsMoved(thread);
    }, 60_000);
    return () => clearTimeout(timer);
  }, [stopping, settling, confirmed, thread]);
  useEffect(() => {
    if (one.state !== 'stopped') setStopped(0);
    setError('');
  }, [one.state]);
  const line = running ? (
    <span className="ib-work-pair" data-goal={goal ? '' : undefined}>
      {goal && <span className="ib-work-goal"><span className="ib-work-dot" /><bdi>{goal}</bdi></span>}
      <span className="ib-work-activity">
        {!goal && <span className="ib-work-dot" />}
        {awake ? <RollingAction phrase={action} shared={false} shown={shown.current} /> : action}
        <span className="ib-work-meta">{duration}</span>
      </span>
    </span>
  ) : (
    <span className="ib-worker-end">
      <strong>{settling ? 'Stopping…' : stopped > 1 ? 'Stopped all ' + stopped : [states[one.state], duration].filter(Boolean).join(' · ')}</strong>
      {writable && <span>Reply to continue with the same context.</span>}
    </span>
  );
  return <>
    {error && <div className="ib-worker-error" role="alert">{error}</div>}
    <div className="ib-work-strip" data-work-strip="" data-worker-state={one.state}>
      <span className="ib-work-line" ref={ref}>
        {steps?.steps.length || list?.length ? <StepsPopover
          trigger={button => <Popover.Trigger ref={button} className="ib-work-button" title="Show actions">{line}</Popover.Trigger>}
          list={id => <>
            {!!list?.length && <StepsList list={{ steps: list }} />}
            {steps && <StepList steps={steps} now={time ?? one.started_at} id={id} />}
          </>}
        /> : line}
      </span>
      {pending && one.can?.includes('stop') &&
        <button className="ib-worker-stop" data-run-stop="" type="button" onClick={stop} disabled={!!stopping}
          title={count === 1 ? 'Stop ' + one.name : 'Stop ' + one.name + ' and all unfinished workers under it'}>
          <span />{stopping ? 'Stopping…' : count > 1 ? 'Stop all ' + count : 'Stop'}
        </button>}
    </div>
  </>;
}

/** Ordinary threads keep a local Back stack. A coordinator opens workers as tabs instead. */
export function ThreadWithWorkers({ pane: props, Conversation }: {
  pane: ThreadPaneProps;
  Conversation: ComponentType<ThreadPaneProps & { sub?: WorkerView }>;
}) {
  const [path, setPath] = useState<{ thread: string; stack: InboxSubagentView[] } | null>(null);
  const id = props.thread.thread_id;
  const stack = path?.thread === id ? path.stack : [];
  const selected = props.subagent ?? stack.at(-1);
  const enter = useCallback((one: InboxSubagentView) => {
    setPath(previous => ({ thread: id, stack: [...(previous?.thread === id ? previous.stack : []), one] }));
  }, [id]);
  const open = props.openSubagent ?? enter;
  useEffect(() => { if (path && path.thread !== id) setPath(null); }, [path, id]);
  const back = props.subagent ? props.onClose : () => setPath({ thread: id, stack: stack.slice(0, -1) });
  if (!selected?.draft_id) return <OpenSubagent.Provider value={open}><Conversation {...props} /></OpenSubagent.Provider>;
  return <SubagentThread key={selected.key} parent={props.thread} machine={props.machine?.id ?? null}
    selected={selected} visible={!props.parked && !props.covered} open={open} onBack={back}>
    {view => <Conversation {...props} sub={view} thread={view.thread} onClose={back} run={null} sent={null}
      coordinatorChat={false} sketchHeader={null} row={null} draftSignal={props.draftSignals?.of(view.draftId)}
      threadSteps={null} onFull={undefined} onSeen={undefined} seenThrough={Number.MAX_SAFE_INTEGER}
      onArchive={undefined} onMarkRead={undefined} onMarkUnread={undefined} speakerNames={null} tagSeam={null}
      onSide={undefined} replyWords={null} replyPart={null} onOpenCanvas={null} questionsExtra={null} />}
  </SubagentThread>;
}

function SubagentThread({ parent, machine, selected, onBack, open, visible, children }: {
  parent: InboxThread; machine: string | null; selected: InboxSubagentView; onBack: () => void;
  open: (worker: InboxSubagentView) => void; visible: boolean; children: (view: WorkerView) => ReactNode;
}) {
  const held = useThreadSubagents(parent.thread_id, machine, { parked: !visible, rows: 'live', open: selected.key, every: true });
  const all = held?.subagents ?? [];
  const current = all.find(s => s.key === selected.key);
  const one = current ?? selected;
  const writable = !!current?.can?.includes('tell') && current.draft_id === selected.draft_id;
  const conversation = useMemo(() => workerConversation(parent, selected), [parent, selected]);
  const branch = workerDescendants(one.key, all);
  const from = parent.thread_name || parent.subject || parent.project.name;
  const header = <div className="ib-worker-heading">
    <button type="button" aria-label="Back to thread" className="ib-iconbtn" onClick={onBack}><Icon name="chevL" size={18} /></button>
    <HostMark host="claude-code" />
    <div><strong dir="auto">{one.name}</strong><button type="button" onClick={onBack}>From {from}</button></div>
  </div>;
  const body = <>
    {held?.work?.report && <div className="ib-worker-result"><strong>Result</strong><div dir="auto">{held.work.report}</div></div>}
    {branch.length > 0 && <div className="ib-worker-children">
      <strong>{branch.length} {branch.length === 1 ? 'subagent' : 'subagents'}</strong>
      {branch.map(s => <button type="button" key={s.key} disabled={!s.draft_id} onClick={() => open(s)}>
        <span aria-hidden="true">↳</span><bdi>{s.name}</bdi><span>{states[s.state]}</span>
      </button>)}
    </div>}
  </>;
  const strip = current ? <WorkerStrip one={current} held={held} thread={parent.thread_id} branch={branch}
    machine={machine} visible={visible} writable={writable} /> :
    <div className="ib-worker-end">{held ? 'This worker is no longer available.' : 'Loading worker…'}</div>;
  return children({ ...conversation, key: one.key, draftId: selected.draft_id!, header, body, strip, writable });
}
