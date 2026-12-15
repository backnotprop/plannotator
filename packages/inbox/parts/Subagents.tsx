import { useCallback, useMemo, useState } from 'react';
import { inboxSubagentUnfinished, type InboxSubagentView } from '@plannotator/core/inbox-subagents';
import { VisibleRows } from '../coordinator/VisibleRows';
import { useThreadSubagents } from '../data/subagents';
import { SubagentRow, subagentLines, type SubagentLine } from './SubagentRow';

/** How many finished ones show before "Show more". */
const ENDED_SHOWN = 5;

const plural = (n: number) => `${n} ${n === 1 ? 'subagent' : 'subagents'}`;

/** "3 subagents working · 1 paused · 12 finished · 1 waiting on you": only the parts there are. */
export function subagentsSummary(all: readonly InboxSubagentView[], moreFinished = 0): string {
  const working = all.filter((one) => one.state === 'working' || one.state === 'waiting').length;
  const paused = all.filter((one) => one.state === 'paused').length;
  const ended = all.length - working - paused + moreFinished;
  const parts = [[working, 'working'], [paused, 'paused'], [ended, 'finished']].filter(([n]) => n as number > 0) as [number, string][];
  const asking = all.filter((one) => one.asked).length;
  return [...parts.map(([n, word], i) => (i === 0 ? `${plural(n)} ${word}` : `${n} ${word}`)), ...(asking ? [`${asking} waiting on you`] : [])].join(' · ');
}

/** The ones a subagent started come right after it. */
export function nestedSubagents(all: readonly InboxSubagentView[]): InboxSubagentView[] {
  const keys = new Set(all.map((one) => one.key));
  const under = new Map<string | null, InboxSubagentView[]>();
  for (const one of all) {
    const parent = one.parent && keys.has(one.parent) ? one.parent : null;
    const there = under.get(parent);
    if (there) there.push(one);
    else under.set(parent, [one]);
  }
  const out = new Set<InboxSubagentView>();
  const add = (one: InboxSubagentView) => {
    if (out.has(one)) return;
    out.add(one);
    for (const child of under.get(one.key) ?? []) add(child);
  };
  for (const one of under.get(null) ?? []) add(one);
  // Two that name each other as parent: shown all the same.
  for (const one of all) add(one);
  return [...out];
}

const idOf = (line: SubagentLine) => line.id;

/**
 * A Claude Code session's subagents, under its thread (docs/agent-guides/inbox-subagents.md): one line that says how
 * many, opening to a row for each. A coordinator's are rows of its Threads panel instead (coordinator/panelSubagents.ts).
 * Draws nothing when there are none.
 */
export function Subagents({ threadId, machine = null, onJump }: { threadId: string | null; machine?: string | null; /** To a message in the thread. */ onJump: (messageId: string) => void }) {
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [every, setEvery] = useState(false);
  const held = useThreadSubagents(threadId, machine, { rows: shown, open: shown ? open : null, every: shown && every });
  const all = held?.subagents;
  const lines = useMemo(() => (shown && all ? subagentLines(nestedSubagents(all)) : []), [shown, all]);
  const kindOf = useCallback((line: SubagentLine) => (line.id === open ? 'open' : 'one'), [open]);
  if (!held || !all?.length) return null;
  let ended = 0;
  const visible = every ? lines : lines.filter(({ id, sub }) => inboxSubagentUnfinished(sub.state) || id === open || sub.asked || ++ended <= ENDED_SHOWN);
  const more = lines.length - visible.length + held.more_finished;
  return (
    <section className="ib-sub" aria-label="Subagents">
      <button type="button" className="ib-sub-sum" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {subagentsSummary(all, held.more_finished)}
      </button>
      {shown && (
        <div className="ib-co-scroll"><div className="ib-co-rows"><ul>
          <VisibleRows items={visible} idOf={idOf} kindOf={kindOf} keep={[open]}>
            {(line, place) => <SubagentRow line={line} held={line.id === open ? held : null} place={place} onPeek={setOpen} onJump={onJump} />}
          </VisibleRows>
        </ul></div></div>
      )}
      {/* Under the list, not in it: a long list scrolls, and this stays in sight. */}
      {shown && !every && more > 0 && <button type="button" className="ib-sub-more" onClick={() => setEvery(true)}>Show {more} more</button>}
    </section>
  );
}
