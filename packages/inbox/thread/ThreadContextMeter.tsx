import { memo, useLayoutEffect, useRef } from 'react';
import type { InboxListRow, InboxParticipant } from '@plannotator/core/inbox-types';
import { awaitsThreadContext, contextLevel, threadContext } from '../agents/model';
import { useInboxAgents } from '../agentsList';
import type { MachinesModel } from '../machines';
import { Tip } from '../components/Tip';
import { fitPhoneHead } from '../headFit';

const NO_MACHINES: MachinesModel = { self: null, all: [], linked: [], names: new Map(), away: new Set() };
const NO_ROWS: readonly InboxListRow[] = [];

/** The ring's radius in the 16 px box. */
const R = 6;
const CIRCLE = 2 * Math.PI * R;

/**
 * How full the context window of the thread's live agent is, in the thread's bar after the title (`◔ 63%`; in a
 * coordinator's worker tab, first in its tools strip, hidden where that strip is narrow): what the
 * agent reports on each Inbox poll (`InboxAgent.context`; Claude Code's mod sends it). Several agents: the fullest
 * one's figure, each one's in the tooltip. Muted below 70%, amber from 70%, red from 90% (`contextLevel`); the number
 * always shows, so color is never the only signal. Nothing drawn while no live agent of the thread reports one.
 *
 * A leaf: it reads the list's agents itself, so a poll draws only this, never the thread (the pane reads who the
 * agents are, never what moves on each poll). Memoized: its props are stable, so the pane's own redraws skip it.
 *
 * Nothing in the bar moves for it: it has one width whatever the figure, and that room is there, empty, before a live
 * Claude Code agent's first figure. A phone has no room to keep empty: there the bar is fitted again as the meter
 * comes and goes, and the meter is the first to give way (headFit.ts, `context`).
 */
export const ThreadContextMeter = memo(function ThreadContextMeter({
  participants,
  agentContext,
  machine,
  phone = false,
}: {
  participants: readonly InboxParticipant[];
  agentContext: { rows: readonly InboxListRow[]; machines: MachinesModel } | null;
  /** The thread's machine; null: this one. */
  machine: string | null;
  /** In a phone's bar, which gives way to fit (never a worker tab's strip). */
  phone?: boolean;
}) {
  const groups = useInboxAgents();
  const of = [participants, groups, agentContext?.machines ?? NO_MACHINES, agentContext?.rows ?? NO_ROWS, machine] as const;
  const agents = threadContext(...of);
  const drawn = agents.length > 0;
  const head = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (phone && head.current) fitPhoneHead(head.current);
  }, [phone, drawn]);
  if (!drawn) return !phone && awaitsThreadContext(...of) ? <span className="ib-ctxm" aria-hidden="true" /> : null;
  const fullest = agents.reduce((a, b) => (b.context > a.context ? b : a));
  const n = fullest.context;
  const label = agents.length > 1 ? `Context ${n}% used: ${agents.map((a) => `${a.name} ${a.context}%`).join(', ')}` : `Context ${n}% used`;
  const tip =
    agents.length > 1 ? (
      <span className="ib-ctxm-tip">
        {agents.map((a) => (
          <span key={a.session}>
            <bdi>{a.name}</bdi> · {a.context}% context used
          </span>
        ))}
      </span>
    ) : (
      `${agents[0]!.name} · ${n}% context used`
    );
  return (
    <Tip content={tip}>
      <span ref={(el) => void (el && (head.current = el.closest<HTMLElement>('.ib-phead')))} className="ib-ctxm" role="img" aria-label={label} data-thread-context={n} data-level={contextLevel(n)}>
        <svg className="ib-ctxm-ring" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle className="ib-ctxm-track" cx="8" cy="8" r={R} />
          <circle className="ib-ctxm-fill" cx="8" cy="8" r={R} strokeDasharray={`${(CIRCLE * n) / 100} ${CIRCLE}`} transform="rotate(-90 8 8)" />
        </svg>
        <span className="ib-ctxm-n" aria-hidden="true">
          {n}%
        </span>
      </span>
    </Tip>
  );
});
