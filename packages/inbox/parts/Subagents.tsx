import { useState } from 'react';
import { inboxSubagentUnfinished, type InboxSubagentView, type InboxSubagentWork } from '@plannotator/core/inbox-subagents';
import { StepsPie } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { useThreadSubagents } from '../data/subagents';
import { StepsList } from '../steps/StepsList';
import { StepList, stepTime, useSecondClock } from './RunSteps';

/** How many finished ones show before "Show all". */
const ENDED_SHOWN = 5;

const STATE_WORDS: Record<InboxSubagentView['state'], string> = {
  working: 'Working',
  waiting: 'Waiting',
  paused: 'Paused',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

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

const filesWords = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

/** What an open row's subagent made of its own: its checklist, then each message it wrote, a press from its place in the thread. */
function Work({ work, onJump }: { work: InboxSubagentWork; onJump: (messageId: string) => void }) {
  return (
    <div className="ib-sub-work">
      {work.checklist.length > 0 && <StepsList list={{ steps: work.checklist }} />}
      {work.sent.map((sent) => (
        <button key={sent.message_id} type="button" className="ib-sub-sent" onClick={() => onJump(sent.message_id)}>
          <span dir="auto">{sent.words || (sent.open ? 'A question' : 'A message')}</span>
          {sent.files ? <i>{filesWords(sent.files)}</i> : null}
        </button>
      ))}
    </div>
  );
}

/** The ones a subagent started come right after it, one step in. */
export function nestedSubagents(all: readonly InboxSubagentView[]): { one: InboxSubagentView; depth: number }[] {
  const keys = new Set(all.map((one) => one.key));
  const under = new Map<string | null, InboxSubagentView[]>();
  for (const one of all) {
    const parent = one.parent && keys.has(one.parent) ? one.parent : null;
    under.set(parent, [...(under.get(parent) ?? []), one]);
  }
  const out: { one: InboxSubagentView; depth: number }[] = [];
  const placed = new Set<string>();
  const add = (one: InboxSubagentView, depth: number) => {
    if (placed.has(one.key)) return;
    placed.add(one.key);
    out.push({ one, depth });
    for (const child of under.get(one.key) ?? []) add(child, depth + 1);
  };
  for (const one of under.get(null) ?? []) add(one, 0);
  // Two that name each other as parent: shown all the same.
  for (const one of all) add(one, 0);
  return out;
}

/**
 * A Claude Code session's subagents, under its thread and in a coordinator's Threads panel (docs/agent-guides/inbox-subagents.md):
 * one line that says how many, opening to a row for each, and a row opening to its steps. Draws nothing when there are none.
 */
export function Subagents({ threadId, machine = null, place, onJump = () => {} }: { threadId: string | null; machine?: string | null; place: 'thread' | 'panel'; /** To a message in the thread. */ onJump?: (messageId: string) => void }) {
  const [shown, setShown] = useState(place === 'panel');
  const [open, setOpen] = useState<string | null>(null);
  const [everyEnded, setEveryEnded] = useState(false);
  const held = useThreadSubagents(threadId, machine, shown, shown ? open : null);
  const all = held?.subagents ?? [];
  useSecondClock(shown && all.some((one) => one.state === 'working'));
  if (!held || all.length === 0) return null;
  const now = Date.now() - held.ahead;
  const rows = nestedSubagents(all);
  let ended = 0;
  const visible = rows.filter(({ one }) => inboxSubagentUnfinished(one.state) || everyEnded || one.key === open || one.asked || ++ended <= ENDED_SHOWN);
  return (
    <section className="ib-sub" data-subagents={place} aria-label="Subagents">
      <button type="button" className="ib-sub-sum" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {subagentsSummary(all, held.more_finished)}
      </button>
      {shown && (
        <ul className="ib-sub-rows">
          {visible.map(({ one, depth }) => {
            const isOpen = open === one.key;
            const steps = isOpen && held.open?.launch_id === one.key ? held.open : null;
            // A paused one's last step was cut off when it was last heard, and is not going on now.
            const cut = steps && one.state === 'paused' && steps.ended_at === undefined ? steps.heard_at : null;
            return (
              <li key={one.key} data-subagent={one.id} data-state={one.state}>
                <button type="button" className="ib-sub-row" aria-expanded={isOpen} style={depth ? { paddingLeft: 8 + Math.min(depth, 4) * 14 } : undefined} onClick={() => setOpen(isOpen ? null : one.key)}>
                  <span className="ib-sub-dot" aria-hidden="true" />
                  <span className="ib-sub-name">{one.name}</span>
                  <span className="ib-sub-state">
                    {one.checklist && (
                      <span className="ib-sub-list" aria-label={`${one.checklist.done} of ${one.checklist.total} done`}>
                        <StepsPie done={one.checklist.done} total={one.checklist.total} size={11} />
                        <span aria-hidden="true">{one.checklist.done}/{one.checklist.total}</span>
                      </span>
                    )}
                    {STATE_WORDS[one.state]}
                  </span>
                  {/* Paused, no clock runs: nothing does. */}
                  <i>{one.state === 'paused' ? '' : stepTime((one.ended_at ?? now) - one.started_at)}</i>
                  {one.doing && inboxSubagentUnfinished(one.state) && (
                    <span className="ib-sub-doing">{one.doing.detail ? `${one.doing.label} · ${one.doing.detail}` : one.doing.label}</span>
                  )}
                </button>
                {one.asked && <button type="button" className="ib-sub-asked" onClick={() => onJump(one.asked!)}>Waiting on you ›</button>}
                {isOpen && held.work && <Work work={held.work} onJump={onJump} />}
                {steps && steps.steps.length > 0 && (
                  <div className="ib-sub-steps"><StepList steps={cut === null ? steps : { ...steps, ended_at: cut }} now={cut ?? now} id={`ib-sub-${one.key}`} /></div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {/* Under the list, not in it: a long list scrolls, and this stays in sight. */}
      {shown && visible.length < rows.length && (
        <button type="button" className="ib-sub-more" onClick={() => setEveryEnded(true)}>Show {rows.length - visible.length} more</button>
      )}
    </section>
  );
}
