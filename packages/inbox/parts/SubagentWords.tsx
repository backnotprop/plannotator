import { useLayoutEffect, useMemo, useRef } from 'react';
import type { InboxSubagentView } from '@plannotator/core/inbox-subagents';
import { useThreadSubagents } from '../data/subagents';
import { Icon } from '../icons';
import { activities, isWorking, newestAction, type Activity } from './sharedActivity';
import { Subagents, Workers } from './Subagents';
import { RollingAction } from './WorkLine';

/**
 * What the newest of the thread's working subagents does now ("Reading BerthMenu.tsx"), in the foot's own quiet words:
 * it continues the checklist beside Reply, or stands where the checklist would. Only the ones the server placed in this
 * thread come here (inbox-subagent-place.ts). No count, no clock, no dot: the agent the person talks to stays the one
 * who speaks; how many there are is in what opens. The words change with the coordinator line's roll (RollingAction),
 * at most every few seconds, and simply change under reduced motion. When the last one ends they go.
 */
function Doing({ threadId, machine }: { threadId: string; machine: string | null }) {
  const subs = useThreadSubagents(threadId, machine, { rows: 'live', open: null, every: false, ordinary: true });
  const previous = useRef(new Map<string, Activity>());
  const shown = useRef(new Map<string, number>());
  const live = useMemo(() => activities(subs?.subagents ?? [], previous.current, Date.now() - (subs?.ahead ?? 0)), [subs?.subagents]);
  useLayoutEffect(() => { previous.current = live; }, [live]);
  const actor = useMemo(() => newestAction(live, undefined, shown.current), [live]);
  return <RollingAction phrase={actor?.words ?? 'Starting'} shared shown={shown.current} />;
}

interface Props { threadId: string; machine: string | null; all: readonly InboxSubagentView[]; onJump: (messageId: string) => void }

const newest = (all: readonly InboxSubagentView[]) => all.filter(isWorking).sort((a, b) => b.started_at - a.started_at)[0]?.key ?? null;

/** For the checklist button (steps/StepsButton.tsx `also`): its words while one works, and the subagents under the steps in what opens. */
export function subagentsAlso({ threadId, machine, all, onJump }: Props) {
  const working = all.filter(isWorking).length;
  return {
    words: working ? <span className="ib-st-also" aria-hidden="true"><span className="ib-st-dot">·</span><Doing threadId={threadId} machine={machine} /></span> : null,
    said: working ? `${working} ${working === 1 ? 'subagent' : 'subagents'} working.` : '',
    panel: <div className="ib-sub ib-stp-subs"><Workers threadId={threadId} machine={machine} all={all} onJump={onJump} inside first={newest(all)} /></div>,
  };
}

/** No checklist: the same words where the checklist would stand; a press opens the subagents. Gone when none works. */
export function SubagentWords({ threadId, machine, all, onJump, phone }: Props & { phone: boolean }) {
  if (!all.some(isWorking)) return null;
  return (
    <span className="ib-st-edge" data-sub-words="">
      <Subagents threadId={threadId} machine={machine} all={all} onJump={onJump} line={<>
        <span className="ib-st-also"><Doing threadId={threadId} machine={machine} /></span>
        {!phone && <span className="ib-oq-chev" aria-hidden="true"><Icon name="chevU" size={13} /></span>}
      </>} />
    </span>
  );
}
