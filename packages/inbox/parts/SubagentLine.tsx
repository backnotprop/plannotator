import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { InboxSubagentView } from '@plannotator/core/inbox-subagents';
import { useThreadSubagents } from '../data/subagents';
import { activities, isWorking, newestAction, type Activity } from './sharedActivity';
import { RollingAction } from './WorkLine';

/** Who the line speaks for is the agent the person talks to; its subagents are only counted. */
export const subagentsOnThis = (n: number) => n === 1 ? 'A subagent is on this' : `${n} subagents are on this`;

/**
 * "A subagent is on this · Running the tests · 4 min": what the newest of the thread's working subagents does, in the
 * place of the agent's own line. Only the ones the server placed in this thread come here (inbox-subagent-place.ts).
 * When the last one ends the line goes: it never says done.
 */
export function SubagentLine({ threadId, machine, all }: { threadId: string; machine: string | null; all: readonly InboxSubagentView[] }) {
  const subs = useThreadSubagents(threadId, machine, { rows: 'live', open: null, every: false });
  const previous = useRef(new Map<string, Activity>());
  const shown = useRef(new Map<string, number>());
  const live = useMemo(() => activities(subs?.subagents ?? [], previous.current, Date.now() - (subs?.ahead ?? 0)), [subs?.subagents]);
  useLayoutEffect(() => { previous.current = live; }, [live]);
  const actor = useMemo(() => newestAction(live, undefined, shown.current), [live]);
  const working = all.filter(isWorking);
  const since = Math.min(...working.map(one => one.started_at));
  const now = Date.now() - (subs?.ahead ?? 0);
  const age = Number.isFinite(since) ? Math.max(0, now - since) : 0;
  const [, tick] = useState(0);
  useLayoutEffect(() => {
    const unit = age < 60_000 ? 1000 : 60_000;
    const timer = setTimeout(() => tick(n => n + 1), unit - age % unit);
    return () => clearTimeout(timer);
  }, [age]);
  const elapsed = age < 60_000 ? `${Math.max(1, Math.floor(age / 1000))} s` : `${Math.floor(age / 60_000)} min`;
  return (
    <span className="ib-work-pair" data-sub-line="">
      <span className="ib-work-activity">
        <span className="ib-work-dot" />
        <span className="ib-sub-on">{subagentsOnThis(working.length)}</span>
        <span aria-hidden="true">·</span>
        <RollingAction phrase={actor?.words ?? 'Starting'} shared shown={shown.current} />
        <span className="ib-work-meta">{elapsed}</span>
      </span>
    </span>
  );
}
